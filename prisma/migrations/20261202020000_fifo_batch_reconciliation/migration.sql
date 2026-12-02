-- POS decrements the product's active stock total. The earlier batch model
-- tracked transfers but did not decrement those layers on sale. Reconcile
-- excess active layers by removing sold quantity from the oldest layers.
CREATE TEMPORARY TABLE `_fifo_active_reconcile` AS
SELECT `batch_id`,
  LEAST(`transferred_qty`, GREATEST(0, `total_transferred` - `old_stock_qty` - `prior_transferred`)) AS `remove_qty`
FROM (
  SELECT `b`.`batch_id`, `b`.`product_id`, `b`.`transferred_qty`, `p`.`old_stock_qty`,
    SUM(`b`.`transferred_qty`) OVER (PARTITION BY `b`.`product_id`) AS `total_transferred`,
    COALESCE(SUM(`b`.`transferred_qty`) OVER (
      PARTITION BY `b`.`product_id`
      ORDER BY `b`.`received_at`, `b`.`batch_id`
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ), 0) AS `prior_transferred`
  FROM `product_stock_batches` AS `b`
  JOIN `products` AS `p` ON `p`.`product_id` = `b`.`product_id`
  WHERE `b`.`transferred_qty` > 0
) AS `layers`
WHERE `total_transferred` > `old_stock_qty`;

UPDATE `product_stock_batches` AS `b`
JOIN `_fifo_active_reconcile` AS `r` ON `r`.`batch_id` = `b`.`batch_id`
SET `b`.`transferred_qty` = `b`.`transferred_qty` - `r`.`remove_qty`
WHERE `r`.`remove_qty` > 0;

DROP TEMPORARY TABLE `_fifo_active_reconcile`;

-- Reconstruct untracked recent receipts from their RO/PO line prices where
-- those prices can account for a product's remaining Reserve Stock.
CREATE TEMPORARY TABLE `_fifo_reserve_gaps` AS
SELECT `p`.`product_id`,
  GREATEST(0, `p`.`new_stock_qty` - COALESCE(SUM(`b`.`reserve_qty`), 0)) AS `missing_qty`
FROM `products` AS `p`
LEFT JOIN `product_stock_batches` AS `b` ON `b`.`product_id` = `p`.`product_id`
GROUP BY `p`.`product_id`, `p`.`new_stock_qty`;

CREATE TEMPORARY TABLE `_fifo_untracked_receipts` AS
SELECT `receipt_candidates`.*,
  LEAST(`usable_qty`, GREATEST(0, `missing_qty` - `prior_usable_qty`)) AS `reserve_qty_to_add`
FROM (
  SELECT `poi`.`id` AS `purchase_order_item_id`, `poi`.`product_id`,
    `poi`.`received_qty` - `poi`.`damaged_qty` AS `usable_qty`,
    COALESCE(`poi`.`received_at`, `p`.`last_restocked_at`, `p`.`created_at`) AS `received_at`,
    COALESCE(`poi`.`confirmed_base_price`, `poi`.`unit_cost`, `p`.`base_price`) AS `base_price`,
    COALESCE(`poi`.`confirmed_selling_price`, ROUND(COALESCE(`poi`.`confirmed_base_price`, `poi`.`unit_cost`, `p`.`base_price`) * (1 + `p`.`margin_pct` / 100), 2), `p`.`selling_price`) AS `selling_price`,
    `g`.`missing_qty`,
    COALESCE(SUM(`poi`.`received_qty` - `poi`.`damaged_qty`) OVER (
      PARTITION BY `poi`.`product_id`
      ORDER BY `poi`.`received_at` DESC, `poi`.`id` DESC
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ), 0) AS `prior_usable_qty`
  FROM `purchase_order_items` AS `poi`
  JOIN `products` AS `p` ON `p`.`product_id` = `poi`.`product_id`
  JOIN `_fifo_reserve_gaps` AS `g` ON `g`.`product_id` = `poi`.`product_id` AND `g`.`missing_qty` > 0
  WHERE `poi`.`received_qty` > `poi`.`damaged_qty`
    AND NOT EXISTS (
      SELECT 1 FROM `product_stock_batches` AS `known`
      WHERE `known`.`purchase_order_item_id` = `poi`.`id`
    )
) AS `receipt_candidates`;

INSERT INTO `product_stock_batches`
  (`product_id`, `purchase_order_item_id`, `received_at`, `base_price`, `selling_price`, `reserve_qty`)
SELECT `product_id`, `purchase_order_item_id`, `received_at`, `base_price`, `selling_price`, `reserve_qty_to_add`
FROM `_fifo_untracked_receipts`
WHERE `reserve_qty_to_add` > 0;

DROP TEMPORARY TABLE `_fifo_untracked_receipts`;
DROP TEMPORARY TABLE `_fifo_reserve_gaps`;

-- Any remaining quantity predates receipt-level history. Keep it as a
-- clearly bounded legacy layer at the best catalog price available.
INSERT INTO `product_stock_batches`
  (`product_id`, `received_at`, `base_price`, `selling_price`, `reserve_qty`)
SELECT `p`.`product_id`, COALESCE(`p`.`last_restocked_at`, `p`.`created_at`),
  COALESCE(`p`.`pending_base_price`, `p`.`base_price`),
  COALESCE(`p`.`pending_selling_price`, `p`.`selling_price`),
  GREATEST(0, `p`.`new_stock_qty` - COALESCE(SUM(`b`.`reserve_qty`), 0))
FROM `products` AS `p`
LEFT JOIN `product_stock_batches` AS `b` ON `b`.`product_id` = `p`.`product_id`
GROUP BY `p`.`product_id`, `p`.`last_restocked_at`, `p`.`created_at`, `p`.`pending_base_price`, `p`.`base_price`, `p`.`pending_selling_price`, `p`.`selling_price`, `p`.`new_stock_qty`
HAVING `p`.`new_stock_qty` > COALESCE(SUM(`b`.`reserve_qty`), 0);

-- Preserve pre-batch In Stock as one legacy layer, after correcting any
-- sales that were already reflected in the product quantity but not batches.
INSERT INTO `product_stock_batches`
  (`product_id`, `received_at`, `base_price`, `selling_price`, `transferred_qty`)
SELECT `p`.`product_id`, COALESCE(`p`.`last_restocked_at`, `p`.`created_at`),
  `p`.`base_price`, `p`.`selling_price`,
  GREATEST(0, `p`.`old_stock_qty` - COALESCE(SUM(`b`.`transferred_qty`), 0))
FROM `products` AS `p`
LEFT JOIN `product_stock_batches` AS `b` ON `b`.`product_id` = `p`.`product_id`
GROUP BY `p`.`product_id`, `p`.`last_restocked_at`, `p`.`created_at`, `p`.`base_price`, `p`.`selling_price`, `p`.`old_stock_qty`
HAVING `p`.`old_stock_qty` > COALESCE(SUM(`b`.`transferred_qty`), 0);

-- Keep the catalog price aligned to the oldest active layer. In-stock layers
-- are required to share one price; reserve layers with another price wait for
-- the current active quantity to sell through before they can be transferred.
CREATE TEMPORARY TABLE `_fifo_active_prices` AS
SELECT `product_id`, `base_price`, `selling_price`
FROM (
  SELECT `b`.`product_id`, `b`.`base_price`, `b`.`selling_price`,
    ROW_NUMBER() OVER (PARTITION BY `b`.`product_id` ORDER BY `b`.`received_at`, `b`.`batch_id`) AS `layer_rank`
  FROM `product_stock_batches` AS `b`
  WHERE `b`.`transferred_qty` > 0
) AS `layers`
WHERE `layer_rank` = 1;

UPDATE `products` AS `p`
JOIN `_fifo_active_prices` AS `active` ON `active`.`product_id` = `p`.`product_id`
SET `p`.`base_price` = `active`.`base_price`,
  `p`.`selling_price` = `active`.`selling_price`,
  `p`.`margin_pct` = CASE
    WHEN `active`.`base_price` > 0
      THEN ROUND((`active`.`selling_price` - `active`.`base_price`) / `active`.`base_price` * 100, 2)
    ELSE `p`.`margin_pct`
  END;

DROP TEMPORARY TABLE `_fifo_active_prices`;

UPDATE `products` AS `p`
SET `p`.`pending_base_price` = (
    SELECT `b`.`base_price` FROM `product_stock_batches` AS `b`
    WHERE `b`.`product_id` = `p`.`product_id` AND `b`.`reserve_qty` > 0
    ORDER BY `b`.`received_at`, `b`.`batch_id` LIMIT 1
  ),
  `p`.`pending_selling_price` = (
    SELECT `b`.`selling_price` FROM `product_stock_batches` AS `b`
    WHERE `b`.`product_id` = `p`.`product_id` AND `b`.`reserve_qty` > 0
    ORDER BY `b`.`received_at`, `b`.`batch_id` LIMIT 1
  );
