CREATE TEMPORARY TABLE `_fifo_active_prices` AS
SELECT `product_id`, `base_price`, `selling_price`
FROM (
  SELECT `b`.`product_id`, `b`.`base_price`, `b`.`selling_price`,
    ROW_NUMBER() OVER (PARTITION BY `b`.`product_id` ORDER BY `b`.`received_at`, `b`.`batch_id`) AS `layer_rank`
  FROM `product_stock_batches` AS `b`
  WHERE `b`.`transferred_qty` > 0
) AS `layers`
WHERE `layer_rank` = 1;

-- Older releases could transfer a new price into an already-priced In Stock
-- balance. Return later-price units to Reserve Stock without losing quantity;
-- they can be transferred after FIFO sell-through.
CREATE TEMPORARY TABLE `_fifo_mixed_active` AS
SELECT `b`.`product_id`, SUM(`b`.`transferred_qty`) AS `move_qty`
FROM `product_stock_batches` AS `b`
JOIN `_fifo_active_prices` AS `active` ON `active`.`product_id` = `b`.`product_id`
WHERE `b`.`transferred_qty` > 0
  AND (`b`.`base_price` <> `active`.`base_price` OR `b`.`selling_price` <> `active`.`selling_price`)
GROUP BY `b`.`product_id`;

UPDATE `product_stock_batches` AS `b`
JOIN `_fifo_active_prices` AS `active` ON `active`.`product_id` = `b`.`product_id`
SET `b`.`reserve_qty` = `b`.`reserve_qty` + `b`.`transferred_qty`,
  `b`.`transferred_qty` = 0
WHERE `b`.`transferred_qty` > 0
  AND (`b`.`base_price` <> `active`.`base_price` OR `b`.`selling_price` <> `active`.`selling_price`);

UPDATE `products` AS `p`
JOIN `_fifo_mixed_active` AS `mixed` ON `mixed`.`product_id` = `p`.`product_id`
SET `p`.`old_stock_qty` = `p`.`old_stock_qty` - `mixed`.`move_qty`,
  `p`.`new_stock_qty` = `p`.`new_stock_qty` + `mixed`.`move_qty`;

UPDATE `products` AS `p`
JOIN `_fifo_active_prices` AS `active` ON `active`.`product_id` = `p`.`product_id`
SET `p`.`base_price` = `active`.`base_price`,
  `p`.`selling_price` = `active`.`selling_price`,
  `p`.`margin_pct` = CASE
    WHEN `active`.`base_price` > 0
      THEN ROUND((`active`.`selling_price` - `active`.`base_price`) / `active`.`base_price` * 100, 2)
    ELSE `p`.`margin_pct`
  END;

DROP TEMPORARY TABLE `_fifo_mixed_active`;
DROP TEMPORARY TABLE `_fifo_active_prices`;
